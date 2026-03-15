products_on_sale = ['Chair_Type_1','Chair_Type_2','Chair_Type_3','Chair_Type_4']
sale_prices = [100,120,135,150]
quantities = [1000,1500,1300,1200]
sales_revenue = [price * quantity for price, quantity in zip(sale_prices, quantities)]


